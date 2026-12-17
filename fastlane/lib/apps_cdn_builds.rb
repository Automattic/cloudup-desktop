# frozen_string_literal: true

# Picks builds out of the Apps CDN's `wp/v2/sites/<site>/a8c_cdn_build` REST response.
module AppsCdnBuilds
  module_function

  # The Apps CDN files each build under a term per taxonomy, and lists them in the post's `class_list`
  # as `<taxonomy>-<term slug>`. Term slugs are WordPress' `sanitize_title` of the name.
  def term_class(taxonomy:, name:)
    "#{taxonomy}-#{name.downcase.gsub(/[^a-z0-9]+/, '-').gsub(/\A-|-\z/, '')}"
  end

  def production_builds(builds, product:, version:)
    wanted = [
      term_class(taxonomy: 'product', name: product),
      term_class(taxonomy: 'version', name: version),
      term_class(taxonomy: 'build_type', name: 'Production')
    ]
    builds.select { |build| wanted.all? { |term| build['class_list'].include?(term) } }
  end

  def internal_ids(builds)
    internal = term_class(taxonomy: 'visibility', name: 'Internal')
    builds.select { |build| build['class_list'].include?(internal) }.map { |build| build['id'] }
  end
end
